import { Injectable } from '@nestjs/common';

type Hero = {
    id: number;
    name: string;
    power: string;
};

@Injectable()
export class HeroService {
    
    private readonly heroes: Hero[] = [
        { id: 1, name: 'John', power: 'Time Control' },
        { id: 2, name: 'Alice', power: 'Telekinesis' },
    ];

    async findOne(id: number): Promise<Hero | undefined> {
        return this.heroes.find(hero =>  hero.id === id);
    }

    async findAll(): Promise<Hero[]> {
        return this.heroes;
    }
}
